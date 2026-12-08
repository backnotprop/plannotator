/**
 * The person's assistant's passed-on note as a running Inbox hands it to the thread's owner (inbox-assistant-relay.ts):
 * the real bridge poll and `ownerCommand`, never a command built by hand. Every connection, whatever fields it polls
 * with, gets it as a coordinator's tell goes: `moved` with the assistant's notice first, its words fenced, and never
 * the person's reply wording ("it is their answer to you").
 */
import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { assistantRelayFenceEnd, assistantRelayFenceStart, assistantRelayFenceTag } from "@plannotator/core/inbox-assistant-fence";
import { INBOX_BRIDGE_POLL_PATH, inboxWakeText } from "@plannotator/shared/inbox/connection";
import { assistantRelayNotice } from "@plannotator/shared/inbox/coordinator-words";
import { inboxWakeText as modWakeText } from "../../apps/hook/hooks/mod/inbox-contract";
import { NO_BROWSER } from "../../tests/helpers/no-browser";
import { startInboxServer, type InboxServer } from "./inbox";

const cleanups: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

const SESSION = "ses-owner-1";

async function world() {
  const before = process.env.PLANNOTATOR_BROWSER;
  process.env.PLANNOTATOR_BROWSER = NO_BROWSER;
  cleanups.push(() => {
    if (before === undefined) delete process.env.PLANNOTATOR_BROWSER;
    else process.env.PLANNOTATOR_BROWSER = before;
  });
  const root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-assistant-relay-poll-")));
  cleanups.push(() => rmSync(root, { recursive: true, force: true }));
  const project = join(root, "fern-api");
  mkdirSync(project, { recursive: true });
  const server: InboxServer = await startInboxServer({ dataDir: join(root, "data") });
  cleanups.push(() => server.stop());
  const client = new Client({ name: "assistant-relay-poll-test", version: "1.0.0" });
  await client.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${server.port}/mcp`)));
  cleanups.push(() => client.close());
  const sent = (await client.callTool({ name: "send_message", arguments: { body: "Which header should the client honour?", project_path: project, agent_session: SESSION, agent_host: "claude-code", agent_name: "Claude Code" } })).structuredContent as { thread_id: string };
  const poll = async (fields: Record<string, unknown>) => {
    const response = await fetch(`http://127.0.0.1:${server.port}${INBOX_BRIDGE_POLL_PATH}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${server.token}` },
      body: JSON.stringify({ session: SESSION, host: "claude-code", waitMs: 0, ...fields }),
    });
    return ((await response.json()) as { commands: Record<string, unknown>[] }).commands;
  };
  return { server, thread: sent.thread_id, poll };
}

test("an owner's poll is handed the passed-on note as a coordinator's tell: the notice first, the words fenced, never the person's answer", async () => {
  const w = await world();
  const note = w.server.store.tellAsCoordinator(w.thread, {
    body: "Use Retry-After.",
    to: { host: "claude-code", session: SESSION },
    coordinator_note: { coordinator: "cloud.0123456789ab", name: "Charlie's dot", host: "cloud-dot", kind: "assistant" },
  })!;
  const tag = assistantRelayFenceTag(note.id);
  const notice = assistantRelayNotice("Charlie's dot");
  // A connection with today's poll fields, and one that sends none of them: the same command.
  for (const fields of [{ tags: true, steer_polls: true }, {}]) {
    const command = (await w.poll(fields)).find((c) => c.id === note.id)!;
    expect(command).toMatchObject({ moved: true, notice });
    for (const text of [inboxWakeText(command as never), modWakeText(command as never)]) {
      expect(text.split("\n")[1]).toBe(notice);
      expect(text).toContain(`${assistantRelayFenceStart(tag)}\n> Use Retry-After.\n${assistantRelayFenceEnd(tag)}`);
      expect(text).not.toContain("it is their answer to you");
    }
  }
});
