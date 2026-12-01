/**
 * Multiple Inboxes: the wake command for an item in a thread held in another Inbox than the first
 * (inbox-reply-command.ts), with no Inbox running. What can regress: the wake asking the first Inbox, which does not
 * hold the thread, so it goes out with no title, no details line, no steps line, no owner for a tag, and never asks
 * the agent to name a thread the person started.
 */
import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openInboxStores } from "@plannotator/shared/inbox/stores";
import { createInboxReplyCommand } from "./inbox-reply-command";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const BOX = "box_01M8PV5Z31XYPWTBAVWNMJYG3A";
const AGENT = { kind: "agent" as const, host: "claude-code", session: "ses_a", name: null };

function world() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-reply-command-stores-")));
  roots.push(root);
  const stores = openInboxStores(join(root, "data"));
  // The first Inbox holds a thread of its own, so it is not empty.
  const first = stores.first.ensureProject({ name: "ledger", root: "/work/ledger" });
  stores.first.sendMessage({ project_id: first.id, author: AGENT, body: "Another thread." });
  const box = stores.of(BOX);
  const project = box.ensureProject({ name: "ledger", root: "/work/ledger" });
  const { replyCommand } = createInboxReplyCommand({ stores, baseUrl: () => "http://127.0.0.1:1/inbox", stepsOn: () => true });
  return { stores, box, project, replyCommand };
}

test("a reply in a second Inbox's thread wakes its owner with the thread's details line and steps", () => {
  const w = world();
  const asked = w.box.sendMessage({ project_id: w.project.id, author: AGENT, body: "Retry a 409?" }).message;
  w.box.setThreadSteps({ thread_id: asked.thread_id, agent: AGENT, steps: [{ step: "Retry once", status: "doing" }, { step: "Ship it", status: "todo" }] });
  const reply = w.box.sendReply(asked.id, { words: "Yes, once.", idempotency_key: "r1" }).reply;
  const command = w.replyCommand(reply);
  expect(command.context?.messages).toBe(2);
  expect(command.steps).toEqual({ done: 0, total: 2, doing: "Retry once" });
});

test("a tagged session's wake there names the thread's owner", () => {
  const w = world();
  const asked = w.box.sendMessage({ project_id: w.project.id, author: AGENT, body: "Retry a 409?" }).message;
  const tag = { host: "codex", session: "ses_t", label: null, wakes: true };
  const reply = w.box.sendReply(asked.id, { words: "Codex: check it.", idempotency_key: "r1", tags: [tag] } as never).reply;
  const command = w.replyCommand(reply, false, "ses_t");
  expect(command.tagged).toEqual({ owner: "Claude Code" });
  expect(command.subject).toBe("Retry a 409?");
});

test("a thread the person started there, with no name, asks the agent to name it", () => {
  const w = world();
  const started = w.box.startPersonThread({ project_id: w.project.id, body: "Rename the ledger.", to: { host: "claude-code", session: "ses_b" }, idempotency_key: "k1" }).message;
  const command = w.replyCommand(started, false, "ses_b");
  expect(command).toMatchObject({ new_thread: true, name_thread: true });
  // The person's reply to the agent's answer, with no address: it goes to the agent it answers, still asked to name it.
  const answer = w.box.sendMessage({ project_id: w.project.id, author: { ...AGENT, session: "ses_b" }, body: "Renaming.", reply_to: started.id }).message;
  const reply = w.box.sendReply(answer.id, { words: "Thanks.", idempotency_key: "r2" }).reply;
  expect(w.replyCommand(reply).name_thread).toBe(true);
});
