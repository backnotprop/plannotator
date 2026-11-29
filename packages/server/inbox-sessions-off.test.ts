import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { INBOX_BRIDGE_POLL_PATH, INBOX_OFF_POLL_FIELD, INBOX_OFF_TOOL_TEXT, INBOX_WAKES_META_KEY } from "@plannotator/shared/inbox/connection";
import { INBOX_SESSION_OFF_UNSEEN_MS, readInboxSessionsOff, writeInboxSessionOff } from "@plannotator/shared/inbox/session-off-file";
import { startInboxServer, type InboxServer } from "./inbox";
import { createInboxSessionsOff } from "./inbox-sessions-off";

const roots: string[] = [];
const servers: InboxServer[] = [];
const clients: Client[] = [];

afterEach(async () => {
  for (const client of clients.splice(0)) await client.close().catch(() => {});
  for (const server of servers.splice(0)) server.stop();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const scratch = () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-inbox-sessions-off-")));
  roots.push(root);
  return root;
};

const CODEX = "019a1b2c-3d4e-7f80-9a1b-2c3d4e5f6a7b";

describe("a CLI agent's session with its Inbox turned off", () => {
  test("it lasts while the session does something, never because the window or a wake looked, and ends when the session is gone", () => {
    const dataDir = join(scratch(), "data");
    const day = 24 * 60 * 60 * 1000;
    let clock = 1_000_000;
    let status: "alive" | "dead" | null = "alive";
    const applied: [string, boolean][] = [];
    const off = createInboxSessionsOff({ dataDir, statusOf: () => status, apply: (session, value) => applied.push([session, value]), now: () => clock });
    writeInboxSessionOff(dataDir, "codex", CODEX, true, clock);
    expect(off.refresh(CODEX)).toBe(true);
    expect(applied).toEqual([[CODEX, true]]);
    clock += 6 * day;
    off.seen(CODEX);
    clock += 6 * day;
    expect(off.isOff(CODEX)).toBe(true);
    clock += INBOX_SESSION_OFF_UNSEEN_MS - 6 * day - 1;
    expect(off.isOff(CODEX)).toBe(true);
    clock += 1;
    expect(off.isOff(CODEX)).toBe(false);

    writeInboxSessionOff(dataDir, "codex", CODEX, true, clock);
    expect(off.isOff(CODEX)).toBe(true);
    status = "dead";
    expect(off.isOff(CODEX)).toBe(false);
    expect(readInboxSessionsOff(dataDir, clock)).toEqual({});
    status = "alive";
    expect(off.isOff(CODEX)).toBe(false);
  });

  test("its sends are refused with the one line while reads still work, and on lets it send again", async () => {
    const root = scratch();
    const project = join(root, "harbor");
    mkdirSync(project, { recursive: true });
    const dataDir = join(root, "data");
    const server = await startInboxServer({ dataDir });
    servers.push(server);
    const client = new Client({ name: "inbox-sessions-off-test", version: "1.0.0" });
    await client.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${server.port}/mcp`)));
    clients.push(client);
    const turn = async (value: boolean) => {
      writeInboxSessionOff(dataDir, "codex", CODEX, value);
      const answer = await fetch(`http://127.0.0.1:${server.port}/api/inbox/control/session-off`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${server.token}` },
        body: JSON.stringify({ session: CODEX }),
      });
      expect(await answer.json()).toEqual({ off: value });
    };
    const send = () =>
      client.callTool({ name: "send_message", arguments: { body: "The harbor build is green. Merge?", project_path: project, agent_session: CODEX, agent_host: "codex" } }) as Promise<{
        isError?: boolean;
        content: { text: string }[];
        structuredContent?: { thread_id: string };
      }>;

    await turn(true);
    const refused = await send();
    expect(refused.isError).toBe(true);
    expect(refused.content[0]!.text).toBe(INBOX_OFF_TOOL_TEXT);
    const searched = (await client.callTool({ name: "search", arguments: { query: "harbor", project_path: project } })) as { isError?: boolean };
    expect(searched.isError).not.toBe(true);

    await turn(false);
    const sent = await send();
    expect(sent.isError).not.toBe(true);
    expect(sent.structuredContent?.thread_id).toBeString();
  });

  test("a Part 1 session whose connection says off is refused too, as `plannotator inbox call` reaches it", async () => {
    const root = scratch();
    const project = join(root, "harbor");
    mkdirSync(project, { recursive: true });
    const server = await startInboxServer({ dataDir: join(root, "data") });
    servers.push(server);
    const client = new Client({ name: "inbox-sessions-off-test", version: "1.0.0" });
    await client.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${server.port}/mcp`)));
    clients.push(client);
    await fetch(`http://127.0.0.1:${server.port}${INBOX_BRIDGE_POLL_PATH}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${server.token}` },
      body: JSON.stringify({ session: "ses-off", host: "claude-code", project_path: project, waitMs: 0, busy: false, [INBOX_OFF_POLL_FIELD]: true }),
    });
    const refused = (await client.callTool({
      name: "send_message",
      arguments: { body: "The harbor build is green. Merge?", project_path: project, agent_session: "ses-off", agent_host: "claude-code" },
      _meta: { [INBOX_WAKES_META_KEY]: true },
    })) as { isError?: boolean; content: { text: string }[] };
    expect(refused.content[0]!.text).toBe(INBOX_OFF_TOOL_TEXT);
  });

  test("a session whose own connection keeps its switch ignores the file: never refused, and the route says so", async () => {
    const root = scratch();
    const project = join(root, "harbor");
    mkdirSync(project, { recursive: true });
    const dataDir = join(root, "data");
    const server = await startInboxServer({ dataDir });
    servers.push(server);
    const client = new Client({ name: "inbox-sessions-off-test", version: "1.0.0" });
    await client.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${server.port}/mcp`)));
    clients.push(client);
    const headers = { "Content-Type": "application/json", Authorization: `Bearer ${server.token}` };
    await fetch(`http://127.0.0.1:${server.port}${INBOX_BRIDGE_POLL_PATH}`, {
      method: "POST",
      headers,
      body: JSON.stringify({ session: "ses-own", host: "claude-code", project_path: project, waitMs: 0, busy: false, [INBOX_OFF_POLL_FIELD]: false }),
    });
    writeInboxSessionOff(dataDir, "claude-code", "ses-own", true);
    const said = await fetch(`http://127.0.0.1:${server.port}/api/inbox/control/session-off`, { method: "POST", headers, body: JSON.stringify({ session: "ses-own" }) });
    expect(await said.json()).toEqual({ off: false, polls: true });
    const sent = (await client.callTool({
      name: "send_message",
      arguments: { body: "The harbor build is green. Merge?", project_path: project, agent_session: "ses-own", agent_host: "claude-code" },
      _meta: { [INBOX_WAKES_META_KEY]: true },
    })) as { isError?: boolean };
    expect(sent.isError).not.toBe(true);
  });
});
