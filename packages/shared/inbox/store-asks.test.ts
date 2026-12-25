/**
 * A thread's asks in the store. The failures these guard: an agent's late write undoing the person's mark, an ask
 * linked to a message it did not come from, a mark told to one agent and undone by another, asks lost at a restart or when another session takes the thread, a message
 * named as unlogged again after its ask was made, and a deleted thread whose asks survive it.
 */
import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { InboxAuthor } from "@plannotator/core/inbox-types";
import { ASKS_FILE, STEPS_FILE } from "./schema";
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

test("the person's mark stands over each agent until that one is told, line and all; one that was told moves it on", () => {
  const { store, thread, person } = world();
  person("Warn before two boats get the same berth.");
  store.setThreadAsks({ thread_id: thread, agent: AGENT, asks: [{ key: "berth", name: "Warn about a double berth", state: "complete", now: "Live" }] });
  store.markThreadAsk(thread, "berth", false);
  expect(store.threadAsks(thread)[0]).toMatchObject({ state: "open" });
  expect(store.threadAsks(thread)[0]!.now).toBeUndefined();
  expect(store.takeAskMarks(thread, "ses_b").map((ask) => ask.key)).toEqual(["berth"]);
  store.setThreadAsks({ thread_id: thread, agent: NEXT, asks: [{ key: "berth", state: "in-progress", now: "Looking again" }] });

  const late = { thread_id: thread, agent: AGENT, asks: [{ key: "berth", state: "complete", now: "Fixed and live" }] };
  expect(store.setThreadAsks(late).kept).toEqual(["berth"]);
  expect(store.setThreadAsks({ ...late, asks: [{ key: "berth", now: "Fixed and live" }] }).kept).toEqual(["berth"]);
  expect(store.threadAsks(thread)[0]).toMatchObject({ state: "in-progress", now: "Looking again" });
  expect(store.takeAskMarks(thread, "ses_a").map((ask) => ask.key)).toEqual(["berth"]);
  expect(store.takeAskMarks(thread, "ses_a")).toEqual([]);
  expect(store.setThreadAsks(late).kept).toEqual([]);
  expect(store.threadAsks(thread)[0]).toMatchObject({ state: "complete", now: "Fixed and live" });
  expect(store.threadAsks(thread)[0]!.mark).toBeUndefined();
});

test("an ask links to a message of the person's only when the agent replied to it and it is the only new one", () => {
  const { store, thread, person, agent } = world();
  const first = person("Print the map on one page.");
  const answer = agent("It prints now.", first);
  store.setThreadAsks({ thread_id: thread, agent: AGENT, asks: [{ key: "print", name: "Print on one page", state: "complete" }], reply_to: first, answer });
  expect(store.threadAsks(thread)[0]).toMatchObject({ message_id: first, answer_id: answer });

  person("Hold two berths.");
  const later = person("And make the tide table bigger.");
  store.setThreadAsks({ thread_id: thread, agent: AGENT, asks: [{ key: "berths", name: "Hold two berths" }, { key: "tide", name: "Bigger tide table" }], reply_to: later });
  expect(store.threadAsks(thread).slice(1).map((ask) => ask.message_id)).toEqual([undefined, undefined]);

  const two = person("Sort the boats, and add a print view.");
  store.setThreadAsks({ thread_id: thread, agent: AGENT, asks: [{ key: "sort", name: "Sort the boats" }], reply_to: two });
  person("Thanks, looks good so far.");
  store.setThreadAsks({ thread_id: thread, agent: AGENT, asks: [{ key: "view", name: "A print view" }], reply_to: two });
  expect(store.threadAsks(thread).slice(3).map((ask) => ask.message_id)).toEqual([two, undefined]);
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

test("a start never writes for asks: with a thread's first line damaged, its replies, steps and asks stay on disk", () => {
  const { dir, store, project, thread, open, person } = world();
  person("Make the tide table readable.");
  person("And sort the boats.");
  store.setThreadSteps({ thread_id: thread, agent: AGENT, steps: [{ step: "Bigger type", status: "doing" }] });
  store.setThreadAsks({ thread_id: thread, agent: AGENT, asks: [{ key: "tide", name: "Readable tide table" }] });
  const folder = join(dir, "inbox", "projects", project.key);
  const messages = join(folder, "messages.jsonl");
  writeFileSync(messages, readFileSync(messages, "utf8").replace("{", "#"));
  const files = [messages, join(folder, STEPS_FILE), join(folder, ASKS_FILE)];
  const before = files.map((file) => readFileSync(file, "utf8"));
  expect(open().threadAsks(thread)).toEqual([]);
  expect(files.map((file) => readFileSync(file, "utf8"))).toEqual(before);
});
