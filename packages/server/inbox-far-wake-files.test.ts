/**
 * A file on a message that tags an agent of a linked computer, on two real Inboxes linked both ways. The thread, and
 * so the file, is on one computer; the agent runs on the other. What regresses: the agent's words naming a path that
 * is only on the thread's computer.
 */
import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { INBOX_BRIDGE_POLL_PATH, inboxWakeText, parseInboxBridgeCommands } from "@plannotator/shared/inbox/connection";
import { fetchFarFile } from "../../apps/hook/server/inbox-call-far-fetch";
import { waitFor } from "../../tests/helpers/inbox-world";
import { startInboxServer, type InboxServer } from "./inbox";
import { boatFiles } from "./inbox-launch-boat-files";
import "../../tests/helpers/real-process-timeout";

type Json = Record<string, any>;
const undo: (() => unknown)[] = [];
afterEach(async () => {
  for (const step of undo.splice(0).reverse()) await step();
});
const at = (s: InboxServer) => `http://127.0.0.1:${s.port}`;
const getJson = async (s: InboxServer, path: string) => (await (await fetch(`${at(s)}${path}`)).json()) as Json;
const post = (s: InboxServer, path: string, body: object) =>
  fetch(`${at(s)}${path}`, { method: "POST", headers: { "Content-Type": "application/json", Origin: at(s) }, body: JSON.stringify({ serverSession: s.serverSession, ...body }) });

test("a file on a message that tags an agent on the other computer", async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-far-wake-files-")));
  undo.push(() => rmSync(root, { recursive: true, force: true }));
  for (const [key, value] of [["PLANNOTATOR_TEST_SANDBOX", "1"], ["PLANNOTATOR_DATA_DIR", root]] as const) {
    const before = process.env[key];
    process.env[key] = value;
    undo.push(() => (before === undefined ? delete process.env[key] : (process.env[key] = before)));
  }
  const start = async (name: string) => {
    const server = await startInboxServer({ dataDir: join(root, name), binaryPath: null, phones: false, tailscale: () => ({ status: 1, stdout: "", stderr: "tailscale: not here" }) });
    undo.push(() => server.stop());
    return server;
  };
  const studio = await start("studio");
  const laptop = await start("laptop");
  const folder = join(root, "harbor");
  mkdirSync(folder);
  const call = async (s: InboxServer, name: string, args: Json) => {
    const client = new Client({ name: "far-wake-files", version: "1.0.0" });
    await client.connect(new StreamableHTTPClientTransport(new URL(`${at(s)}/mcp`)));
    const said = (await client.callTool({ name, arguments: args })) as { content: { text: string }[]; structuredContent?: Json; isError?: boolean };
    await client.close();
    expect(said.isError, said.content[0]?.text).toBeFalsy();
    return said;
  };
  const poll = async () => {
    const response = await fetch(`${at(laptop)}${INBOX_BRIDGE_POLL_PATH}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${laptop.token}` },
      body: JSON.stringify({ session: "ses-laptop", host: "pi", waitMs: 0, project_path: folder, started_at: Date.now(), busy: false, tags: true }),
    });
    return parseInboxBridgeCommands(await response.text());
  };
  const offered = (await (await post(laptop, "/api/inbox/machines/offer", {})).json()) as Json;
  expect((await post(studio, "/api/inbox/machines/link", { link: offered.link, address: at(laptop), back: at(studio) })).status).toBe(201);
  const laptopId = offered.machine.id as string;
  const studioId = (await getJson(studio, "/api/inbox/health")).inbox_id as string;
  for (const [here, there] of [[studio, laptopId], [laptop, studioId]] as const)
    await waitFor("both see each other", async () => ((await getJson(here, "/api/inbox/machines")).machines as Json[]).find((m) => m.id === there)?.state === "online");
  await poll();

  const asked = (await call(studio, "send_message", { project_path: folder, subject: "Harbor map", body: "Which colours?", agent_session: "ses-studio", agent_host: "claude-code" })).structuredContent!;
  const uploaded = (await (await fetch(`${at(studio)}/api/inbox/uploads?${new URLSearchParams({ name: "notes.md", serverSession: studio.serverSession })}`, { method: "POST", headers: { "Content-Type": "application/octet-stream" }, body: "# Colours\n" })).json()) as Json;
  const sent = await post(studio, `/api/inbox/messages/${asked.message_id}/reply`, { idempotency_key: "tag-1", words: "Use the colours in this file.", questions: [], tags: [{ host: "pi", session: "ses-laptop", machine: laptopId }], uploads: [uploaded.upload.upload_id] });
  expect([sent.status, sent.status === 200 ? "" : await sent.text()]).toEqual([200, ""]);
  const reply = ((await sent.json()) as Json).reply.id as string;

  let wake: any;
  await waitFor("the wake on the laptop", async () => (wake = (await poll()).find((command) => command.id === reply)) !== undefined);
  console.log(`== WAKE\n${inboxWakeText(wake).replaceAll(root, "<root>")}\n== END`);
  const read = await call(laptop, "read_thread", { thread_id: asked.thread_id, agent_session: "ses-laptop" });
  console.log(`== READ_THREAD\n${read.content.map((c) => c.text).join("\n").replaceAll(root, "<root>")}\n== END`);
  const file = laptop.store ? /'(\{"message_id":"[^']+)'/.exec(read.content.map((c) => c.text).join("\n"))?.[1] : undefined;
  console.log("== COMMAND", file);
  if (file) {
    const got = await fetchFarFile({ ...JSON.parse(file), folder: "." }, folder, { port: laptop.port, token: laptop.token });
    console.log("== FETCHED", JSON.stringify(got).replaceAll(root, "<root>"), got.ok ? readFileSync(got.saved.path, "utf8") : "");
  }
  const boat = boatFiles({ key: "k", dir: join(root, "laptop", "inbox"), home: () => "/home/agent", fetch: (async () => { throw new Error("asked boat"); }) as never });
  console.log("== BOAT WORDS UNCHANGED", (await boat("m1", wake.body)) === wake.body);

  expect(wake.body, "the words name the thread's computer's folder").not.toContain(join(root, "studio"));
}, 60_000);
