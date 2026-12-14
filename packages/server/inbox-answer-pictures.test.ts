/**
 * A picture pasted into a question card's answer, through the real routes: the reply route attaches the answer's
 * file itself, so a Send from a window that lists no `uploads` (the phone app, an older linked window, a second tab)
 * still gives the agent the file by its path on disk; and Take back makes it that answer's pending upload again, so a
 * second Send attaches it anew and names the new reply's file. Starts an Inbox: CI or boat only.
 */
import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import type { InboxMessage, InboxQuestion, InboxReplyDraft, InboxUpload } from "@plannotator/core/inbox-types";
import { startInboxServer, type InboxServer } from "./inbox";

const roots: string[] = [];
const servers: InboxServer[] = [];
const clients: Client[] = [];

afterEach(async () => {
  for (const client of clients.splice(0)) await client.close().catch(() => {});
  for (const server of servers.splice(0)) server.stop();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");
const BODY = ["The landing page is drafted.", "", ":::question", "Which hero image for the landing page?", "", "- [ ] Dunes", "- [ ] Harbor at dusk", ":::"].join("\n");

async function setup() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-inbox-answer-pictures-")));
  roots.push(root);
  const project = join(root, "harbor");
  mkdirSync(project, { recursive: true });
  const dataDir = join(root, "data");
  const server = await startInboxServer({ dataDir });
  servers.push(server);
  const client = new Client({ name: "inbox-answer-pictures-test", version: "1.0.0" });
  await client.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${server.port}/mcp`)));
  clients.push(client);
  const asked = (await client.callTool({ name: "send_message", arguments: { body: BODY, project_path: project, agent_session: "ses-pi", agent_host: "pi" } })) as {
    structuredContent: { message_id: string; thread_id: string };
  };
  const base = `http://127.0.0.1:${server.port}`;
  const post = async (path: string, body: object) => {
    const res = await fetch(`${base}${path}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ serverSession: server.serverSession, ...body }) });
    return { status: res.status, json: (await res.json()) as Record<string, unknown> };
  };
  const upload = await (async () => {
    const res = await fetch(`${base}/api/inbox/uploads?name=hero.png&serverSession=${server.serverSession}`, { method: "POST", body: PNG });
    return ((await res.json()) as { upload: InboxUpload }).upload;
  })();
  const messageId = asked.structuredContent.message_id;
  const question = async (): Promise<InboxQuestion> => {
    const res = await fetch(`${base}/api/inbox/threads/${asked.structuredContent.thread_id}`);
    const { thread } = (await res.json()) as { thread: { messages: { id: string; questions?: InboxQuestion[] }[] } };
    return thread.messages.find((m) => m.id === messageId)!.questions![0]!;
  };
  const q = await question();
  const picked = await post(`/api/inbox/messages/${messageId}/picks`, {
    questions: [{ key: q.key, revision: q.revision, answer: { v: 1, key: q.key, kind: q.kind, prompt: q.prompt, selected: [], other: "This one, cropped", images: [{ path: `${upload.upload_id}/hero.png`, name: "hero" }] } }],
  });
  expect(picked.status).toBe(200);
  // A Send as a window that never drew the picture makes it: the question listed, no `uploads`.
  const send = async (key: string) => {
    const now = await question();
    const sent = await post(`/api/inbox/messages/${messageId}/reply`, { idempotency_key: key, words: "", questions: [{ key: now.key, revision: now.revision }] });
    expect(sent.status).toBe(200);
    return sent.json.reply as InboxMessage;
  };
  return { dataDir, post, send, question };
}

const agentLine = (reply: InboxMessage) => `**Attached images:**\n- [hero] \`${reply.attachments![0]!.path}\``;

test("a Send that lists no uploads still attaches the answer's picture, and the agent reads its path in the data folder", async () => {
  const { dataDir, send, question } = await setup();
  const reply = await send("send-1");
  expect(reply.attachments?.map((a) => [a.name, a.kind])).toEqual([["hero.png", "image"]]);
  expect(reply.attachments![0]!.path.startsWith(dataDir)).toBe(true);
  expect(readFileSync(reply.attachments![0]!.path)).toEqual(PNG);
  expect(reply.body).toContain(agentLine(reply));
  expect((await question()).answer?.images).toEqual([{ path: `${reply.attachments![0]!.id}/hero.png`, name: "hero" }]);
});

test("Take back puts the picture back in the answer, not the box; Send again attaches it anew and names the new reply's file", async () => {
  const { post, send, question } = await setup();
  const first = await send("send-1");
  const taken = await post(`/api/inbox/messages/${first.id}/take-back`, {});
  expect(taken.status).toBe(200);
  expect((taken.json.draft as InboxReplyDraft | null)?.files ?? []).toEqual([]);
  const back = (await question()).answer?.images ?? [];
  expect(back).toHaveLength(1);
  expect(back[0]!.path).toMatch(/^upl_[0-9A-Z]+\/hero\.png$/);

  const second = await send("send-2");
  expect(second.attachments).toHaveLength(1);
  expect(second.attachments![0]!.id).not.toBe(first.attachments![0]!.id);
  expect(second.body).toContain(agentLine(second));
  expect(second.body).not.toContain(first.attachments![0]!.path);
});
