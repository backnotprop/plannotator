/**
 * #3869 through the Inbox's real doors: a Claude Code session in an Orca chat (its mod's poll names the chat,
 * INBOX_ORCA_CHAT_POLL_FIELD) that Orca put to sleep. Starts a real Inbox on a temp data dir, with the Orca stand-in
 * (tests/helpers/fake-orca.ts, as Orca 1.4.281's CLI answers) as the only `orca` its agent environment finds; no Orca
 * and no agent run. What can regress: the sessions route calling such a session ended (the window's "This Claude Code
 * session has ended" and "Saved for Claude Code. That session has ended; …") while Orca can still wake its chat; a
 * reply to it waiting instead of ringing that chat with one doorbell `orca orchestration send`, or being marked
 * delivered before the chat's mod took it;
 * and, when Orca can't (the chat gone, Orca closed, an older mod that names no chat), anything but today's ended state.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import type { InboxThread } from "@plannotator/core/inbox-types";
import { INBOX_BRIDGE_EVENT_PATH, INBOX_BRIDGE_POLL_PATH, INBOX_ORCA_CHAT_POLL_FIELD, INBOX_ORCA_DOORBELL_BODY, INBOX_WAKES_META_KEY } from "@plannotator/shared/inbox/connection";
import { makeFakeOrca, type FakeOrcaState } from "../../tests/helpers/fake-orca";
import { startInboxServer, type InboxServer } from "./inbox";
import { createAgentEnvironmentFor } from "./inbox-agents";
import { realProcessTimeout } from "../../tests/helpers/real-process-timeout";
realProcessTimeout();

const SESSION = "6f1c2d3e-4b5a-4c6d-8e7f-0a1b2c3d4e5f";
const CHAT = "3540ecf3-47c3-4876-b825-81bf5d6b3595";

const roots: string[] = [];
const servers: InboxServer[] = [];
const clients: Client[] = [];
afterEach(async () => {
  for (const client of clients.splice(0)) await client.close().catch(() => {});
  for (const server of servers.splice(0)) server.stop();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

async function setup(orca: Partial<FakeOrcaState> = {}) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-orca-wake-server-")));
  roots.push(root);
  const project = join(root, "shop");
  const home = join(root, "home");
  for (const dir of [project, home]) mkdirSync(dir, { recursive: true });
  const fake = makeFakeOrca(root, { running: true, repos: [], chats: { [CHAT]: { kind: "chat", open: true } }, ...orca }, "orca-ide");
  const clock = { now: Date.now() };
  const agentEnvironment = createAgentEnvironmentFor({ platform: "linux", homeDir: home, env: { PATH: `${fake.binDir}:/usr/bin:/bin`, HOME: home } });
  // The wake reads the same clock: a chat that slept 15 minutes is past the doorbell's wait after a start.
  const server = await startInboxServer({ dataDir: join(root, "data"), agentEnvironment, sessionsNow: () => clock.now, orcaWake: { now: () => clock.now } });
  servers.push(server);
  const client = new Client({ name: "inbox-orca-chat-wake-test", version: "1.0.0" });
  await client.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${server.port}/mcp`)));
  clients.push(client);
  const base = `http://127.0.0.1:${server.port}`;
  const asked = (await client.callTool({
    name: "send_message",
    arguments: { subject: "Ship it?", body: "Ship the worker today?", project_path: project, agent_session: SESSION, agent_host: "claude-code", agent_name: "Claude Code" },
    _meta: { [INBOX_WAKES_META_KEY]: true },
  })).structuredContent as { message_id: string; thread_id: string };
  /** One poll from the mod (`chat`: the Orca chat it names; null: an older mod): the ids it was handed. */
  const poll = async (chat: string | null): Promise<string[]> => {
    const response = await fetch(`${base}${INBOX_BRIDGE_POLL_PATH}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${server.token}` },
      body: JSON.stringify({ session: SESSION, host: "claude-code", project_path: project, waitMs: 0, ...(chat ? { [INBOX_ORCA_CHAT_POLL_FIELD]: chat } : {}) }),
    });
    expect(response.status).toBe(200);
    return (((await response.json()) as { commands?: { id: string }[] }).commands ?? []).map((command) => command.id);
  };
  /** The mod says it put one in (its `delivered` event). */
  const delivered = async (id: string) => {
    const response = await fetch(`${base}${INBOX_BRIDGE_EVENT_PATH}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${server.token}` },
      body: JSON.stringify({ session: SESSION, host: "claude-code", type: "delivered", id }),
    });
    expect(response.status).toBe(200);
  };
  const asker = async () => ((await (await fetch(`${base}/api/inbox/threads/${asked.thread_id}/sessions?asker=${SESSION}`)).json()) as { asker: { live: boolean } }).asker;
  const reply = async (words: string) => {
    const response = await fetch(`${base}/api/inbox/messages/${asked.message_id}/reply`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ serverSession: server.serverSession, idempotency_key: `k-${words}`, words }),
    });
    expect(response.status).toBe(200);
    return ((await response.json()) as { reply: { id: string } }).reply;
  };
  const thread = async (): Promise<InboxThread> => ((await (await fetch(`${base}/api/inbox/threads/${asked.thread_id}`)).json()) as { thread: InboxThread }).thread;
  /** Orca put the chat's Claude to sleep: no poll for longer than every grace. */
  const sleep = () => {
    clock.now += 15 * 60_000;
  };
  const sends = () => fake.calls().filter((call) => call.argv[0] === "orchestration" && call.argv[1] === "send");
  return { fake, poll, delivered, asker, reply, thread, sleep, sends, asked };
}

const waitFor = async (check: () => boolean | Promise<boolean>, ms = 5000) => {
  const until = Date.now() + ms;
  while (!(await check()) && Date.now() < until) await Bun.sleep(25);
  return check();
};

describe("a Claude Code session in an Orca chat that Orca put to sleep", () => {
  test("is still there while Orca has its chat; a reply rings it with one doorbell mail, and is delivered only once the mod took it", async () => {
    const w = await setup();
    await w.poll(CHAT);
    w.sleep();
    expect(await waitFor(async () => (await w.asker()).live === true)).toBe(true);

    const sent = await w.reply("Yes, after the freeze.");
    expect(await waitFor(() => w.sends().length === 1)).toBe(true);
    expect(w.sends()[0]!.argv).toContain(`orca_session_id:${CHAT}`);
    // Only the doorbell: none of the reply's words; the reply is not marked delivered by the mail.
    expect(w.fake.mail()[0]!.body).toBe(INBOX_ORCA_DOORBELL_BODY);
    await Bun.sleep(200);
    expect((await w.thread()).messages.find((m) => m.id === sent.id)!.delivery).toBeUndefined();
    // The chat woke: its mod's poll is handed the reply, and its `delivered` marks it; no second mail.
    expect(await w.poll(CHAT)).toContain(sent.id);
    await w.delivered(sent.id);
    expect(await waitFor(async () => !!(await w.thread()).messages.find((m) => m.id === sent.id)?.delivery)).toBe(true);
    expect((await w.thread()).messages.find((m) => m.id === sent.id)!.delivery).toMatchObject({ host: "claude-code", session: SESSION });
    await Bun.sleep(200);
    expect(w.sends()).toHaveLength(1);
  });

  for (const [name, orca, chat] of [
    ["its chat is gone from Orca", { chats: {} }, CHAT],
    ["Orca is closed", { running: false }, CHAT],
    ["an older mod that names no chat", {}, null],
  ] as const) {
    test(`${name}: it reads as ended, as before, and the reply waits`, async () => {
      const w = await setup(orca);
      await w.poll(chat);
      w.sleep();
      await w.asker();
      // Orca answered (or was never asked): the reading stands.
      await Bun.sleep(300);
      expect((await w.asker()).live).toBe(false);
      const sent = await w.reply("Yes, after the freeze.");
      await Bun.sleep(300);
      expect(w.sends()).toHaveLength(0);
      expect((await w.thread()).messages.find((m) => m.id === sent.id)!.delivery).toBeUndefined();
      if (chat === null) expect(w.fake.calls()).toHaveLength(0);
    });
  }
});
