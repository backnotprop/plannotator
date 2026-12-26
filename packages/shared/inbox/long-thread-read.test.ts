import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { InboxStore } from "./store";

const dir = realpathSync(mkdtempSync(join(tmpdir(), "inbox-long-read-")));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

// What regresses: an agent's read of a long thread holds the Inbox for seconds, the whole thread read again for each reply in it.
test("a read of every reply in a thread does not read the thread's questions once per reply", () => {
  const store = InboxStore.open(dir);
  const project = store.ensureProject({ name: "queue", root: "/src/queue" });
  const author = { kind: "agent" as const, host: "claude-code", session: "ses_a", name: null };
  const root = store.sendMessage({ project_id: project.id, author, subject: "Queue", body: "Started." }).message;
  const replies: string[] = [];
  for (let i = 0; i < 40; i++) {
    const asked = store.sendMessage({ project_id: project.id, author, reply_to: root.id, body: `Step ${i} is in.` }).message;
    replies.push(store.sendReply(asked.id, { words: "Go on.", idempotency_key: `r${i}` }).reply.id);
  }
  const inner = store as unknown as { questionRecords: (id: string) => unknown[] };
  const read = inner.questionRecords.bind(store);
  let reads = 0;
  inner.questionRecords = (id) => (reads++, read(id));
  store.recordAgentRead(replies, "ses_b");
  expect(replies.every((id) => store.message(id)!.read_by_agent?.session === "ses_b")).toBe(true);
  expect(reads).toBeLessThan(10 * replies.length);
});
