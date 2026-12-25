/**
 * A thread's asks in the store. The failures these guard: an agent's late write undoing the person's mark, an ask
 * linked to a message it did not come from, asks lost at a restart or when another session takes the thread, a message
 * named as unlogged again after its ask was made, and a deleted thread whose asks survive it.
 */
import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { InboxAuthor } from "@plannotator/core/inbox-types";
import { ASKS_FILE } from "./schema";
import { InboxStore } from "./store";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const AGENT: InboxAuthor = { kind: "agent", host: "claude-code", session: "ses_a", name: "Claude Code" };
const NEXT: InboxAuthor = { kind: "agent", host: "codex", session: "ses_b", name: "Codex" };

function world() {
  const dir = mkdtempSync(join(tmpdir(), "plannotator-inbox-asks-"));
  roots.push(dir);
  let now = Date.parse("2026-12-25T14:00:00.000Z");
  const open = () => InboxStore.open(dir, { now: () => new Date((now += 1000)) });
  const store = open();
  const project = store.ensureProject({ name: "harbor", root: "/work/harbor" });
  const thread = store.sendMessage({ project_id: project.id, author: AGENT, body: "The harbor map is up.", subject: "Harbor map" }).message.id;
  let key = 0;
  const person = (words: string) => store.sendReply(thread, { idempotency_key: `k${++key}`, words }).reply.id;
  const agent = (body: string, reply_to: string) => store.sendMessage({ project_id: project.id, author: AGENT, body, reply_to }).message.id;
  return { dir, store, project, thread, open, person, agent };
}

test("the person's mark stands over an agent that has not heard of it, and is told once", () => {
  const { store, thread, person } = world();
  person("Warn before two boats get the same berth.");
  store.setThreadAsks({ thread_id: thread, agent: AGENT, asks: [{ key: "berth", name: "Warn about a double berth", state: "complete", now: "Live" }] });
  store.markThreadAsk(thread, "berth", false);
  expect(store.threadAsks(thread)[0]).toMatchObject({ state: "open" });
  expect(store.threadAsks(thread)[0]!.now).toBeUndefined();
  store.setThreadAsks({ thread_id: thread, agent: AGENT, asks: [{ key: "berth", state: "complete" }] });
  expect(store.threadAsks(thread)[0]!.state).toBe("open");
  expect(store.takeAskMarks(thread).map((ask) => ask.key)).toEqual(["berth"]);
  expect(store.takeAskMarks(thread)).toEqual([]);
  store.setThreadAsks({ thread_id: thread, agent: AGENT, asks: [{ key: "berth", state: "complete" }] });
  expect(store.threadAsks(thread)[0]!.state).toBe("complete");
});

test("an ask links to the person's message only when it can be no other", () => {
  const { store, thread, person, agent } = world();
  const first = person("Print the map on one page.");
  const answer = agent("It prints now.", first);
  store.setThreadAsks({ thread_id: thread, agent: AGENT, asks: [{ key: "print", name: "Print on one page", state: "complete" }], reply_to: first, answer });
  expect(store.threadAsks(thread)[0]).toMatchObject({ message_id: first, answer_id: answer });

  person("Hold two berths.");
  const later = person("And make the tide table bigger.");
  store.setThreadAsks({ thread_id: thread, agent: AGENT, asks: [{ key: "berths", name: "Hold two berths" }, { key: "tide", name: "Bigger tide table" }], reply_to: later });
  expect(store.threadAsks(thread).slice(1).map((ask) => ask.message_id)).toEqual([undefined, undefined]);
});

test("a message is unlogged until an ask is made after it, whoever the agent is; asks outlive a restart and leave with their thread", () => {
  const { dir, store, project, thread, open, person } = world();
  const asked = person("Make the tide table readable.");
  expect(store.unloggedWords(thread, "ses_a").fresh).toEqual([asked]);
  store.setThreadAsks({ thread_id: thread, agent: AGENT, asks: [{ key: "tide", name: "Readable tide table", state: "doing" }] });
  expect(store.unloggedWords(thread, "ses_b").fresh).toEqual([]);

  const next = open();
  next.setThreadAsks({ thread_id: thread, agent: NEXT, asks: [{ key: "tide", state: "complete", now: "Live since Tuesday" }] });
  expect(next.threadAsks(thread)).toMatchObject([{ key: "tide", name: "Readable tide table", state: "complete", now: "Live since Tuesday", message_id: asked }]);

  const file = join(dir, "inbox", "projects", project.key, ASKS_FILE);
  expect(existsSync(file)).toBe(true);
  next.deleteThread(thread);
  expect(next.threadAsks(thread)).toEqual([]);
  expect(existsSync(file) ? readFileSync(file, "utf8") : "").not.toContain("tide");
});
