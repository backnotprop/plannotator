import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { InboxStore } from "./store";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function world() {
  dirs.push(mkdtempSync(join(tmpdir(), "coordinator-waiting-")));
  const store = InboxStore.open(dirs.at(-1)!);
  const project = store.ensureProject({ name: "ledger", root: "/work/ledger" });
  const { message } = store.sendMessage({ project_id: project.id, author: { kind: "agent", host: "pi", session: "ses_a", name: null }, body: "The PR is up.", wakes: true });
  const thread = message.thread_id;
  const tell = store.tellAsCoordinator(thread, { body: "Rename the flag.", to: { host: "pi", session: "ses_a" }, coordinator_note: { coordinator: "coo_1", name: "Desk", host: "pi", kind: "tell" } })!;
  return { store, thread, message, tell, waiting: () => store.coordinatorWaiting(thread, "coo_1").map((one) => one.id) };
}

// The thread's read mark counted for them: "the agent already has it", and it was delivered later all the same.
test("a tell another agent read, or that a later message overtook, still waits and can be taken back", () => {
  const read = world();
  read.store.markAgentChecked(read.thread, Number.POSITIVE_INFINITY, undefined, "ses_b");
  expect(read.waiting()).toEqual([read.tell.id]);
  expect(read.store.takeBackAsCoordinator(read.tell.id, "coo_1").taken_back_at).toBeTruthy();
  expect(read.store.pendingReplies("ses_a")).toEqual([]);

  const passed = world();
  const reply = passed.store.sendReply(passed.message.id, { words: "Thanks", idempotency_key: "k" }).reply;
  passed.store.recordDelivery(reply.id, { host: "pi", session: "ses_a" });
  expect(passed.waiting()).toEqual([passed.tell.id]);
});

test("one delivered, being handed over, another coordinator's or the person's own is never taken back", () => {
  const { store, message, tell, waiting } = world();
  const mine = store.sendReply(message.id, { words: "Mine", idempotency_key: "k" }).reply;
  expect(() => store.takeBackAsCoordinator(tell.id, "coo_2")).toThrow();
  expect(() => store.takeBackAsCoordinator(mine.id, "coo_1")).toThrow();
  store.handover.hand(tell, "ses_a", "pi");
  expect(waiting()).toEqual([]);
  expect(() => store.takeBackAsCoordinator(tell.id, "coo_1")).toThrow("already has");
  store.handover.giveBack(tell.id, "ses_a");
  expect(waiting()).toEqual([tell.id]);
  store.recordDelivery(tell.id, { host: "pi", session: "ses_a" });
  expect(waiting()).toEqual([]);
  expect(() => store.takeBackAsCoordinator(tell.id, "coo_1")).toThrow("already has");
});

const note = (kind: "send" | "tell") => ({ coordinator: "coo_1", name: "Desk", host: "pi", kind });
function sent() {
  dirs.push(mkdtempSync(join(tmpdir(), "coordinator-waiting-")));
  const store = InboxStore.open(dirs.at(-1)!);
  const project = store.ensureProject({ name: "ledger", root: "/work/ledger" });
  const brief = store.startPersonThread({ project_id: project.id, idempotency_key: "k1", thread_name: "Changelog", to: { host: "pi", session: "ses_a" }, body: "Draft the changelog.", coordinator_note: note("send") }).message;
  return { store, brief, waiting: () => store.coordinatorWaiting(brief.thread_id, "coo_1") };
}

// done named nothing, and the agent woke later and did the original job.
test("the message a thread began with is named with a later tell, marked while it can't be taken back", () => {
  const { store, brief, waiting } = sent();
  expect(waiting()).toEqual([{ id: brief.id, at: brief.created_at }]);
  const tell = store.tellAsCoordinator(brief.thread_id, { body: "And bump the version.", to: { host: "pi", session: "ses_a" }, coordinator_note: note("tell") })!;
  expect(waiting()).toEqual([{ id: brief.id, at: brief.created_at, stays: true }, { id: tell.id, at: tell.created_at }]);
  expect(() => store.takeBackAsCoordinator(brief.id, "coo_1")).toThrow();
  store.recordDelivery(brief.id, { host: "pi", session: "ses_a" });
  expect(waiting().map((one) => one.id)).toEqual([tell.id]);
});

test("another agent read the thread: the message sent to its own agent still waits and is taken back", () => {
  const { store, brief, waiting } = sent();
  store.markAgentChecked(brief.thread_id, Number.POSITIVE_INFINITY, undefined, "ses_b");
  expect(waiting().map((one) => one.id)).toEqual([brief.id]);
  expect(store.takeBackAsCoordinator(brief.id, "coo_1").taken_back_at).toBeTruthy();
  expect(store.pendingReplies("ses_a")).toEqual([]);
});
