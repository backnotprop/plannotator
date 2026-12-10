/**
 * A sent reply's records through the real routes, what the window's quiet list draws from: the thread's files read
 * carries the comments a Send made on messages' text (`sent_message_annotations`) beside those on files
 * (`earlier_annotations`), and the window's thread read carries the person's own words (`own_words`) and how many
 * comments the reply carried. What regresses: the field missing (every reply falls back to text), drafts listed, or
 * the own words reaching the agent's read.
 */
import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startInboxServer, type InboxServer } from "./inbox";

const roots: string[] = [];
const servers: InboxServer[] = [];
afterEach(() => {
  for (const server of servers.splice(0)) server.stop();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const comment = (id: string, originalText: string, text: string) => ({ id, type: "COMMENT", blockId: "block-0", startOffset: 0, endOffset: originalText.length, originalText, text, createdA: 1 });

test("the files read serves a reply's comments on message text; the thread read serves its own words, not to agents", async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-inbox-sent-feedback-")));
  roots.push(root);
  const server = await startInboxServer({ dataDir: join(root, "data") });
  servers.push(server);
  const store = server.store;
  const project = store.ensureProject({ name: "harbor", root });
  const asked = store.sendMessage({ project_id: project.id, author: { kind: "agent", host: "claude-code", session: "s1", name: "Claude Code" }, subject: "Fix", body: "The scheduler loads the tide table we load at startup." }).message;
  store.saveMessageAnnotation(asked.id, comment("ann-1", "the tide table", "Which version?"));
  const { reply } = store.sendReply(asked.id, { idempotency_key: "r1", words: "Good find.", feedback: "# Feedback on your messages\n\nmade up", annotation_ids: ["ann-1"] });
  store.saveMessageAnnotation(asked.id, comment("ann-2", "at startup", "A draft."));

  const get = async (path: string) => (await fetch(`http://127.0.0.1:${server.port}/api/inbox${path}`)).json() as Promise<any>;
  const files = await get(`/threads/${asked.thread_id}/attachments`);
  expect(files.sent_message_annotations.map((r: { id: string }) => r.id)).toEqual(["ann-1"]);
  expect(files.sent_message_annotations[0].sent_reply_id).toBe(reply.id);
  expect(files.earlier_annotations).toEqual([]);

  const shown = (await get(`/threads/${asked.thread_id}`)).thread.messages.find((m: { id: string }) => m.id === reply.id);
  expect(shown.own_words).toBe("Good find.");
  expect(shown.sent_annotations).toBe(1);
  expect(shown.body).toBe(reply.body);
  expect(store.agentThread(asked.thread_id)!.messages.find((m) => m.id === reply.id)).not.toHaveProperty("own_words");
});

test("the files read serves a long sent comment cut to what a row shows, flagged; the agent's body keeps it whole", async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-inbox-sent-feedback-")));
  roots.push(root);
  const server = await startInboxServer({ dataDir: join(root, "data") });
  servers.push(server);
  const store = server.store;
  const project = store.ensureProject({ name: "harbor", root });
  const asked = store.sendMessage({ project_id: project.id, author: { kind: "agent", host: "claude-code", session: "s1", name: "Claude Code" }, subject: "Fix", body: "The scheduler loads the tide table we load at startup." }).message;
  const long = "Use the actual arrival when there is one, never the scheduled one. ".repeat(12);
  store.saveMessageAnnotation(asked.id, comment("ann-1", "the tide table", long));
  store.sendReply(asked.id, { idempotency_key: "r1", words: "", feedback: `# Feedback on your messages\n\n${long}`, annotation_ids: ["ann-1"] });

  const files = (await (await fetch(`http://127.0.0.1:${server.port}/api/inbox/threads/${asked.thread_id}/attachments`)).json()) as any;
  const [served] = files.sent_message_annotations;
  expect(served.shown_cut).toEqual({ words: true });
  expect(served.annotation.text.length).toBeLessThanOrEqual(400);
  expect(long.startsWith(served.annotation.text)).toBe(true);
  expect(served.annotation.originalText).toBe("the tide table");
});
